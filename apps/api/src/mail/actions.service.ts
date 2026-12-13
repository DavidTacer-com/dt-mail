import { Inject, Injectable } from "@nestjs/common";
import {
  applyLocalFlagChanges,
  applyLocalMoves,
  enqueueMailJob,
  ensureRoleFolder,
  recordChange,
  expungeLocally,
  isLocalUid,
  lockThreads,
  recordMailChanges,
  sql,
  type Database,
  type FlagChange,
  type Kysely,
  type LocalMove,
  type MailChanges,
  type MailboxRef,
  type MovedLocation,
  type UndoEntry,
  type UndoFlagEntry,
  type UndoMoveEntry,
  type UndoSnoozeEntry,
  type CreatableRole,
  type WritableFlag,
  WRITEBACK_EXPUNGE,
  dismissNudges,
} from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { DRAFT_REMOVE, draftJobKey } from "../drafts/drafts.service.js";
import type { MessageAction, ThreadAction, ViewAction } from "./actions.dto.js";
import type { ThreadView } from "./mail.dto.js";
import { notFound, scopeMailboxes, scopeOf, viewScope, type ViewQuery } from "./mail.queries.js";

// Thread and message actions (TASK-013-1, ADR-031): the change is local at once (the response already shows it), the
// IMAP write-back is a `writeback.flags` mail job of the mailbox (worker, same per-mailbox lock as the sync), and the
// previous state is kept as a single-use undo snapshot. Moves (TASK-013-2, ADR-033) move the locations locally and
// queue a `writeback.moves` job.

export const WRITEBACK_FLAGS = "writeback.flags";
export const WRITEBACK_MOVES = "writeback.moves";
export { WRITEBACK_EXPUNGE };
/** Trash locations removed per transaction when a whole Trash is emptied (each commit is visible at once). */
export const EMPTY_TRASH_BATCH = 2000;
/** Threads changed per transaction by an action on a whole view (TASK-045): each commit is short and visible at once. */
export const VIEW_ACTION_BATCH = 500;

/** One line of JSON on stdout: ids and counts only, never mail content or addresses. */
const log = (line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(line)}\n`);

type MoveAction = Exclude<ThreadAction, FlagAction | "restore" | "deleteForever" | "discardDrafts" | "snooze" | "unsnooze">;
/** The latest wake time a snooze takes (TASK-059): a sanity cap, not a product limit. */
export const SNOOZE_MAX_DAYS = 5 * 366;
/** Moves that end a snooze (TASK-059): deleted or junk mail has nothing to remind of. */
const ENDS_SNOOZE = new Set<string>(["trash", "spam"]);
type Role = "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive";
/**
 * Which locations of a thread a move takes (by the role of their folder; null = an ordinary folder) and where to. Sent
 * and Drafts stay where they are except for trash (Gmail: deleting a conversation deletes your replies too; drafts
 * belong to the composer).
 */
const MOVES: Record<Exclude<MoveAction, "move">, { takes: (role: string | null) => boolean; to: Role | "untrash" }> = {
  archive: { takes: (r) => r === "inbox", to: "archive" },
  moveToInbox: { takes: (r) => r === null || r === "archive", to: "inbox" },
  trash: { takes: (r) => r !== "trash" && r !== "drafts", to: "trash" },
  // Back to Inbox; what the user sent goes back to Sent.
  untrash: { takes: (r) => r === "trash", to: "untrash" },
  spam: { takes: (r) => r === null || r === "inbox" || r === "archive", to: "junk" },
  notSpam: { takes: (r) => r === "junk", to: "inbox" },
};
const isMoveAction = (a: string): a is MoveAction => a === "move" || a in MOVES;
/** Moves that take a conversation out of the Inbox and close its reply reminder (TASK-064). */
const DISMISSES_NUDGE: ReadonlySet<string> = new Set(["archive", "trash", "spam", "move"]);
const isCreatable = (r: string): r is CreatableRole => r === "trash" || r === "archive" || r === "junk";

type FlagAction = "markRead" | "markUnread" | "star" | "unstar";
const FLAG_OF: Record<FlagAction, [WritableFlag, boolean]> = {
  markRead: ["\\Seen", true],
  markUnread: ["\\Seen", false],
  star: ["\\Flagged", true],
  unstar: ["\\Flagged", false],
};
const isFlagAction = (a: string): a is FlagAction => a in FLAG_OF;

interface Target {
  messageId: string;
  threadId: string;
  mailboxId: string;
  receivedAt: Date;
}

export interface ActionOutcome {
  threadIds: string[];
  messageIds: string[];
  undo: { token: string; expiresAt: string } | null;
}

@Injectable()
export class MailActions {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async onThreads(p: Principal, action: ThreadAction, threadIds: string[] | undefined, undoToken: string | undefined, folderId?: string, view?: ThreadView, messageIds?: string[], until?: string): Promise<ActionOutcome> {
    if (action === "restore") return this.restore(p, undoToken!);
    if (!threadIds?.length) throw new ApiException("validation_failed", "threadIds is required", [{ field: "threadIds", issue: "required" }]);
    if (until !== undefined && action !== "snooze") throw new ApiException("validation_failed", "until is only taken with snooze", [{ field: "until", issue: "only_snooze" }]);
    if (action === "snooze" || action === "unsnooze") return this.snooze(p, threadIds, action === "snooze" ? snoozeTime(until) : null);
    if (messageIds && action !== "markRead") throw new ApiException("validation_failed", "messageIds is only taken with markRead", [{ field: "messageIds", issue: "only_mark_read" }]);
    // TASK-018h: a thread move taken in Drafts would move the conversation's received mail and leave the draft (a
    // trash there emptied the user's Inbox). Deleting in Drafts is `discardDrafts`; nothing else moves from there.
    if (view === "drafts" && isMoveAction(action)) throw new ApiException("validation_failed", "Moves are not offered in Drafts; discard the drafts instead", [{ field: "action", issue: "not_in_drafts" }]);
    if (action === "move" && !folderId) throw new ApiException("validation_failed", "folderId is required for move", [{ field: "folderId", issue: "required" }]);
    const targets = await this.messagesOf(p, { threadIds });
    if (action === "deleteForever") return this.deleteForever(p, targets);
    if (action === "discardDrafts") return this.discardDrafts(p, targets);
    if (isMoveAction(action)) {
      const outcome = await this.applyMove(p, action, targets, folderId);
      // TASK-064 (ADR-082): taking a conversation out of the Inbox (archive, delete, spam, move) also closes its reply
      // reminder, which would otherwise bring it back to the top.
      if (DISMISSES_NUDGE.has(action)) await dismissNudges(this.db, p, { threadIds: [...new Set(targets.map((t) => t.threadId))] });
      return outcome;
    }
    if (!isFlagAction(action)) throw new ApiException("validation_failed", "Unknown action", [{ field: "action", issue: "not_supported" }]);
    // Gmail's rules: "unread" and "star" act on the latest message of the conversation, read/unstar on all of them.
    // TASK-058: opening a conversation reads only the messages the reader saw; mail that arrived since stays unread.
    const seen = messageIds && new Set(messageIds);
    const chosen = action === "markUnread" || action === "star" ? latestPerThread(targets) : seen ? targets.filter((t) => seen.has(t.messageId)) : targets;
    return this.applyFlag(p, action, chosen, [...new Set(targets.map((t) => t.threadId))]);
  }

  async onMessages(p: Principal, action: MessageAction, messageIds: string[] | undefined, undoToken: string | undefined): Promise<ActionOutcome> {
    if (action === "restore") return this.restore(p, undoToken!);
    if (!messageIds?.length) throw new ApiException("validation_failed", "messageIds is required", [{ field: "messageIds", issue: "required" }]);
    const targets = await this.messagesOf(p, { messageIds });
    return this.applyFlag(p, action, targets, [...new Set(targets.map((t) => t.threadId))]);
  }

  /** The messages of the given threads / the given messages, all of the caller's mailboxes; any unknown id → 404. */
  private async messagesOf(p: Principal, where: { threadIds: string[] } | { messageIds: string[] }): Promise<Target[]> {
    const scope = await scopeOf(this.db, p);
    const ids = "threadIds" in where ? where.threadIds : where.messageIds;
    if (!scope.mailboxIds.length) throw notFound("threadIds" in where ? "Thread" : "Message");
    let q = this.db
      .selectFrom("messages as m")
      .innerJoin("threads as t", (j) => j.onRef("t.id", "=", "m.thread_id").onRef("t.mailbox_id", "=", "m.mailbox_id"))
      .select(["m.id", "m.thread_id", "m.mailbox_id", "m.received_at"])
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.mailbox_id", "in", scope.mailboxIds);
    q = "threadIds" in where ? q.where("m.thread_id", "in", ids) : q.where("m.id", "in", ids);
    const rows = await q.execute();
    const found = new Set(rows.map((r) => ("threadIds" in where ? r.thread_id! : r.id)));
    if (ids.some((id) => !found.has(id))) throw notFound("threadIds" in where ? "Thread" : "Message");
    return rows.map((r) => ({ messageId: r.id, threadId: r.thread_id!, mailboxId: r.mailbox_id, receivedAt: r.received_at }));
  }

  private async applyFlag(p: Principal, action: FlagAction, targets: Target[], threadIds: string[]): Promise<ActionOutcome> {
    const [flag, value] = FLAG_OF[action];
    return this.db.transaction().execute(async (trx) => {
      const locations = targets.length
        ? await trx
            .selectFrom("message_locations as l")
            .innerJoin("folders as f", "f.id", "l.folder_id")
            .select(["l.folder_id", "l.uid", "f.mailbox_id", "f.uidvalidity"])
            .where("l.tenant_id", "=", p.tenantId)
            .where("l.message_id", "in", targets.map((t) => t.messageId))
            .where("f.missing_since", "is", null)
            .execute()
        : [];
      const changes: FlagChange[] = locations.map((l) => ({ folderId: l.folder_id, uid: String(l.uid), flag, value }));
      const result = await applyLocalFlagChanges(trx, p.tenantId, changes);
      await this.enqueue(trx, p, result.applied.map((a) => a.mailboxId));
      const uidvalidity = new Map(locations.map((l) => [l.folder_id, l.uidvalidity ?? ""]));
      const undo = await this.snapshot(trx, p, result.applied.map((a) => ({ folderId: a.folderId, uidvalidity: uidvalidity.get(a.folderId)!, uid: a.uid, flag: a.flag, value: a.previous })));
      return { threadIds, messageIds: targets.map((t) => t.messageId), undo };
    });
  }

  /**
   * A move of whole threads: every location the action takes goes to the target folder of its mailbox, locally at once
   * (the response shows it); the worker moves the messages on the server. A Trash, Archive or Junk the mailbox has no
   * folder for is created locally first and on the server by the worker (ADR-044). 409 `conflict` and nothing changes
   * when it cannot be: `<role>_folder_not_created` (the server refused it a moment ago) or `no_<role>_folder` (its name is
   * taken by a folder that cannot take the role, or the mailbox has no Inbox).
   */
  private async applyMove(p: Principal, action: MoveAction, targets: Target[], folderId: string | undefined): Promise<ActionOutcome> {
    const threadIds = [...new Set(targets.map((t) => t.threadId))];
    const mailboxIds = [...new Set(targets.map((t) => t.mailboxId))].sort();
    return this.db.transaction().execute(async (trx) => {
      const createdFolders = new Map<string, { id: string; inserted: boolean }>();
      if (action !== "move") {
        const want = MOVES[action].to;
        for (const m of mailboxIds) {
          if (want === "untrash" || want === "inbox") continue; // INBOX always exists (folder discovery requires it)
          if (!isCreatable(want)) continue;
          // Gmail/Outlook: a missing Trash, Archive or Junk is created on first use (ADR-044): locally now, under the
          // mailbox's folders lock (two concurrent actions get one row); the worker creates it on the server first.
          const found = await ensureRoleFolder(trx, { tenantId: p.tenantId, mailboxId: m }, want);
          if (found.kind === "refused") throw new ApiException("conflict", `The server refused to create the ${want} folder`, [{ field: "action", issue: `${want}_folder_not_created` }]);
          if (found.kind === "none") throw new ApiException("conflict", `The mailbox has no ${want} folder`, [{ field: "action", issue: `no_${want}_folder` }]);
          if (found.changed) createdFolders.set(m, { id: found.folderId, inserted: found.inserted });
        }
      }
      const folders = await trx
        .selectFrom("folders")
        .select(["id", "mailbox_id", "special_use", "special_use_secondary", "selectable"])
        .where("tenant_id", "=", p.tenantId)
        .where("mailbox_id", "in", mailboxIds)
        .where("missing_since", "is", null)
        .execute();
      const roleOf = new Map(folders.map((f) => [f.id, f.special_use]));
      // The main folder of the role (a further Sent folder is only listed in the view, ADR-075).
      const byRole = (mailboxId: string, role: Role) => folders.find((f) => f.mailbox_id === mailboxId && f.special_use === role && !f.special_use_secondary && f.selectable)?.id;
      let explicit: { id: string; mailbox_id: string } | undefined;
      if (action === "move") {
        explicit = folders.find((f) => f.id === folderId && f.selectable);
        if (!explicit) throw new ApiException("validation_failed", "Unknown folder", [{ field: "folderId", issue: "unknown" }]);
        if (mailboxIds.some((m) => m !== explicit!.mailbox_id)) throw new ApiException("validation_failed", "Threads of another mailbox", [{ field: "folderId", issue: "other_mailbox" }]);
      } else {
        const want = MOVES[action].to;
        for (const m of mailboxIds) {
          for (const role of want === "untrash" ? (["inbox"] as const) : [want]) {
            if (!byRole(m, role)) throw new ApiException("conflict", `The mailbox has no ${role} folder`, [{ field: "action", issue: `no_${role}_folder` }]);
          }
        }
      }
      // Thread locks of every mailbox first, in id order (the lock order of applyLocalMoves across mailboxes).
      for (const m of mailboxIds) await lockThreads(trx, m);
      const locations = await trx
        .selectFrom("message_locations as l")
        .innerJoin("messages as m", "m.id", "l.message_id")
        .select(["l.folder_id", "l.uid", "l.message_id", "m.mailbox_id", "m.from_addrs"])
        .where("l.tenant_id", "=", p.tenantId)
        .where("l.message_id", "in", targets.map((t) => t.messageId))
        .where("l.folder_id", "in", folders.map((f) => f.id))
        .execute();
      const scope = await scopeOf(trx, p);
      const moves = new Map<string, LocalMove[]>();
      for (const l of locations) {
        const role = roleOf.get(l.folder_id) ?? null;
        let to: string | undefined;
        // To a folder: Sent and Drafts stay, and so do Trash and Junk (TASK-018h: a move took deleted mail back out of Trash).
        if (explicit) to = role === "sent" || role === "drafts" || role === "trash" || role === "junk" ? undefined : explicit.id;
        else {
          const rule = MOVES[action as Exclude<MoveAction, "move">];
          if (!rule.takes(role)) continue;
          if (rule.to === "untrash") {
            const from = (l.from_addrs as { address?: string }[] | null)?.[0]?.address?.toLowerCase();
            to = (from && scope.self.has(from) ? byRole(l.mailbox_id, "sent") : undefined) ?? byRole(l.mailbox_id, "inbox");
          } else to = byRole(l.mailbox_id, rule.to);
        }
        if (!to || to === l.folder_id) continue;
        moves.set(l.mailbox_id, [...(moves.get(l.mailbox_id) ?? []), { folderId: l.folder_id, uid: String(l.uid), toFolderId: to }]);
      }
      const moved: MovedLocation[] = [];
      for (const m of mailboxIds) {
        const list = moves.get(m);
        if (!list) continue;
        const done = await applyLocalMoves(trx, { tenantId: p.tenantId, mailboxId: m }, list);
        if (done.length) await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: m, kind: WRITEBACK_MOVES, payload: {}, dedupeKey: `moves:${m}` });
        moved.push(...done);
      }
      // The new folder rows in the clients' folder lists (after the thread locks: change records take the user's lock).
      // A row made for this action that nothing moved into (e.g. Archive of a thread that is not in the Inbox) goes again.
      for (const [m, f] of createdFolders) {
        if (f.inserted && !moved.some((x) => x.toFolderId === f.id)) await trx.deleteFrom("folders").where("id", "=", f.id).execute();
        else await recordMailChanges(trx, { tenantId: p.tenantId, mailboxId: m }, { labelUpserts: [f.id] });
      }
      // Trash and spam end a snooze (TASK-059); the undo puts it back with the messages.
      const unsnoozed = ENDS_SNOOZE.has(action) && moved.length ? await setSnooze(trx, p.tenantId, threadIds, null, null) : [];
      for (const m of mailboxIds) {
        const mine = unsnoozed.filter((u) => u.mailboxId === m).map((u) => u.threadId);
        if (mine.length) await recordMailChanges(trx, { tenantId: p.tenantId, mailboxId: m }, { threadUpserts: mine });
      }
      const undo = await this.snapshot(trx, p, [
        ...moved.map((x): UndoMoveEntry => ({ kind: "move", messageId: x.messageId, fromFolderId: x.toFolderId, toFolderId: x.fromFolderId, uid: x.uid })),
        ...unsnoozed.map((u) => u.undo),
      ]);
      return { threadIds, messageIds: [...new Set(moved.map((x) => x.messageId))], undo };
    });
  }

  /**
   * Delete forever (TASK-023-1, ADR-045): the threads' locations in Trash go locally at once (copies elsewhere stay, like
   * Gmail's "Delete forever" in Trash), messages left without a location are deleted, and the worker expunges the server
   * copies (`writeback.expunge`). No undo: nothing is kept to put back.
   */
  private async deleteForever(p: Principal, targets: Target[]): Promise<ActionOutcome> {
    const threadIds = [...new Set(targets.map((t) => t.threadId))];
    const mailboxIds = [...new Set(targets.map((t) => t.mailboxId))].sort();
    return this.db.transaction().execute(async (trx) => {
      const locations = await trx
        .selectFrom("message_locations as l")
        .innerJoin("folders as f", "f.id", "l.folder_id")
        .select(["l.folder_id", "l.uid", "f.mailbox_id"])
        .where("l.tenant_id", "=", p.tenantId)
        .where("f.mailbox_id", "in", mailboxIds)
        .where("f.special_use", "=", "trash")
        .where("f.missing_since", "is", null)
        .where("l.message_id", "in", targets.map((t) => t.messageId))
        .execute();
      const messageIds = await this.expunge(trx, p, mailboxIds, locations);
      return { threadIds, messageIds, undo: null };
    });
  }

  /**
   * Discard drafts (TASK-018h): only the threads' drafts go, for good: their locations in a Drafts folder, or flagged
   * `\Draft` outside Trash and Junk (what the Drafts view lists). Locally at once with the IMAP expunge queued
   * (`writeback.expunge`, as delete forever); the caller's own draft rows behind them are deleted as DELETE /drafts/:id
   * does it (`draft.remove` clears copies the sync has not seen yet, a change record per draft). Received and sent mail
   * of the threads is never touched. A draft being sent answers 409 and nothing changes. No undo.
   */
  private async discardDrafts(p: Principal, targets: Target[]): Promise<ActionOutcome> {
    const threadIds = [...new Set(targets.map((t) => t.threadId))];
    const mailboxIds = [...new Set(targets.map((t) => t.mailboxId))].sort();
    return this.db.transaction().execute(async (trx) => {
      const locations = await trx
        .selectFrom("message_locations as l")
        .innerJoin("folders as f", "f.id", "l.folder_id")
        .innerJoin("messages as m", "m.id", "l.message_id")
        .select(["l.folder_id", "l.uid", "f.mailbox_id", "m.draft_id"])
        .where("l.tenant_id", "=", p.tenantId)
        .where("f.mailbox_id", "in", mailboxIds)
        .where("f.missing_since", "is", null)
        .where("l.message_id", "in", targets.map((t) => t.messageId))
        .where((eb) =>
          eb.or([
            eb("f.special_use", "=", "drafts"),
            eb.and([eb("l.draft", "=", true), eb.or([eb("f.special_use", "is", null), eb("f.special_use", "not in", ["trash", "junk"])])]),
          ]),
        )
        .execute();
      const draftIds = [...new Set(locations.map((l) => l.draft_id).filter((id): id is string => !!id))].sort();
      const messageIds = await this.expunge(trx, p, mailboxIds, locations, async () => {
        // After the mailbox and thread locks, before the change lock (the order of DELETE /drafts/:id and the worker).
        if (!draftIds.length) return;
        const own = await trx
          .selectFrom("drafts")
          .select(["id", "mailbox_id"])
          .where("id", "in", draftIds)
          .where("tenant_id", "=", p.tenantId)
          .where("user_id", "=", p.userId)
          .where("deleted_at", "is", null)
          .orderBy("id")
          .forUpdate()
          .execute();
        if (!own.length) return;
        const sending = await trx.selectFrom("outbox").select("id").where("draft_id", "in", own.map((d) => d.id)).where("state", "in", ["scheduled", "sending"]).executeTakeFirst();
        if (sending) throw new ApiException("conflict", "Draft is being sent", [{ field: "threadIds", issue: "sending" }]);
        await trx.updateTable("drafts").set({ deleted_at: sql`now()`, updated_at: sql`now()` }).where("id", "in", own.map((d) => d.id)).where("tenant_id", "=", p.tenantId).execute();
        for (const d of own) await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: d.mailbox_id, kind: DRAFT_REMOVE, payload: { draftId: d.id, mailboxId: d.mailbox_id }, dedupeKey: draftJobKey(d.id) });
        return async () => {
          for (const d of own) await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "draft", entityId: d.id, op: "delete" });
        };
      });
      return { threadIds, messageIds, undo: null };
    });
  }

  /**
   * Read or unread on every thread of a view (TASK-045, ADR-069): the list's filters (view, folder, one mailbox, a domain
   * group or all, unread) instead of ids. Only mail the cache had at `before` (the count's `asOf`; at most now) is changed:
   * a location's `created_at` is when the sync or a move gave it to us, so mail that arrives during the action stays as it
   * is. The view's thread ids are read once (a snapshot: a thread that moves in the list meanwhile is neither missed nor
   * taken twice), then changed in transactions of `VIEW_ACTION_BATCH` threads under the mailbox's thread lock, each with
   * its pending flags, write-back job and change records, as for ids. Running it again finishes what an interrupted run
   * left (idempotent). No undo.
   */
  async onView(p: Principal, action: ViewAction, q: ViewQuery, before: string | undefined): Promise<{ threads: number; changed: number }> {
    const started = Date.now();
    const resolved = await viewScope(this.db, p, q);
    const now = (await sql<{ now: Date }>`select now() as now`.execute(this.db)).rows[0]!.now;
    const cutoff = before && new Date(before) < now ? new Date(before) : now;
    let threads = 0;
    let changed = 0;
    if (resolved) {
      const { mailboxIds, inView } = resolved;
      for (const m of [...mailboxIds].sort()) {
        // Driven by the view's locations (its folders' primary key), not a per-thread EXISTS: with fresh statistics after a
        // big sync the planner ran that one as a nested loop (3 s for 10 000 threads).
        const unread = q.unread === true || action === "markRead" ? sql`and t.unread_count > 0` : q.unread === false ? sql`and t.unread_count = 0` : sql``;
        const all = (
          await sql<{ id: string }>`
            select distinct t.id from message_locations l
              join messages m on m.id = l.message_id
              join threads t on t.id = m.thread_id and t.mailbox_id = m.mailbox_id
            where m.tenant_id = ${p.tenantId} and m.mailbox_id = ${m} and t.last_message_at is not null
              and ${inView} and l.created_at <= ${cutoff} ${unread}
            order by t.id`.execute(this.db)
        ).rows.map((r) => r.id);
        for (let i = 0; i < all.length; i += VIEW_ACTION_BATCH) {
          const batch = all.slice(i, i + VIEW_ACTION_BATCH);
          const done = await this.db.transaction().execute(async (trx) => {
            await lockThreads(trx, m);
            const changes = await viewActionChanges(trx, p.tenantId, m, batch, action, cutoff);
            const result = await applyLocalFlagChanges(trx, p.tenantId, changes);
            await this.enqueue(trx, p, result.applied.map((a) => a.mailboxId));
            return { threads: result.threadIds.length, changed: result.applied.length };
          });
          threads += done.threads;
          changed += done.changed;
        }
      }
    }
    log({ msg: "view action", action, view: q.view, scope: q.mailboxId ? "mailbox" : q.domain !== undefined ? "domain" : "all", threads, changed, ms: Date.now() - started });
    return { threads, changed };
  }

  /**
   * Empties Trash of one of the caller's mailboxes or of all of them (TASK-023-1): every location that is in Trash now
   * goes as with delete forever, in transactions of `EMPTY_TRASH_BATCH` locations (a big Trash never holds the locks for
   * long). Mail that arrives in Trash after the request is left. Returns the number of locations removed.
   */
  async emptyTrash(p: Principal, where: { mailboxId?: string | undefined; domain?: string | undefined }): Promise<number> {
    const scope = await scopeOf(this.db, p);
    const mailboxIds = [...scopeMailboxes(scope, where)].sort();
    const startedAt = (await sql<{ now: string }>`select now()::text as now`.execute(this.db)).rows[0]!.now;
    let removed = 0;
    for (const m of mailboxIds) {
      for (;;) {
        const n = await this.db.transaction().execute(async (trx) => {
          const locations = await trx
            .selectFrom("message_locations as l")
            .innerJoin("folders as f", "f.id", "l.folder_id")
            .select(["l.folder_id", "l.uid", "f.mailbox_id"])
            .where("l.tenant_id", "=", p.tenantId)
            .where("f.mailbox_id", "=", m)
            .where("f.special_use", "=", "trash")
            .where("f.missing_since", "is", null)
            .where(sql<boolean>`l.created_at <= ${startedAt}::timestamptz`)
            .orderBy("l.folder_id")
            .orderBy("l.uid")
            .limit(EMPTY_TRASH_BATCH)
            .execute();
          if (!locations.length) return 0;
          await this.expunge(trx, p, [m], locations);
          return locations.length;
        });
        removed += n;
        if (n < EMPTY_TRASH_BATCH) break;
      }
    }
    return removed;
  }

  /**
   * Local delete forever of these locations, per mailbox in id order; change records last, then the jobs. `rows` runs
   * after the locations went and before any change record (rows of other tables under the same locks); what it returns
   * runs with the change records.
   */
  private async expunge(
    trx: Kysely<Database>,
    p: Principal,
    mailboxIds: string[],
    locations: { folder_id: string; uid: string; mailbox_id: string }[],
    rows?: () => Promise<(() => Promise<void>) | void>,
  ): Promise<string[]> {
    const records: [MailboxRef, MailChanges][] = [];
    const messageIds: string[] = [];
    for (const m of mailboxIds) {
      const mine = locations.filter((l) => l.mailbox_id === m).map((l) => ({ folderId: l.folder_id, uid: String(l.uid) }));
      if (!mine.length) continue;
      const ref = { tenantId: p.tenantId, mailboxId: m };
      const res = await expungeLocally(trx, ref, mine);
      records.push([ref, res.changes]);
      messageIds.push(...res.messageIds);
      if (res.queued) await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: m, kind: WRITEBACK_EXPUNGE, payload: {}, dedupeKey: `expunge:${m}` });
    }
    const recordMore = await rows?.();
    // Last: the per-user change lock comes after every row this transaction touches.
    for (const [ref, changes] of records) await recordMailChanges(trx, ref, changes);
    if (recordMore) await recordMore();
    return messageIds;
  }

  /**
   * Write-back jobs per mailbox that changed (debounced: one queued job per mailbox carries all its pending flags).
   * After the local change, under its thread locks: no worker path holds a `mail_jobs` row or the claim lock while it
   * waits for a thread lock (the lease-expiry revert runs after the claim transaction; review round 1), so this order
   * cannot deadlock, and a job exists for every pending row this transaction commits.
   */
  private async enqueue(trx: Kysely<Database>, p: Principal, mailboxIds: string[]) {
    for (const mailboxId of [...new Set(mailboxIds)].sort()) {
      await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${mailboxId}` });
    }
  }

  private async snapshot(trx: Kysely<Database>, p: Principal, entries: UndoEntry[]) {
    if (!entries.length) return null;
    const row = await trx
      .insertInto("undo_snapshots")
      .values({ tenant_id: p.tenantId, user_id: p.userId, entries: JSON.stringify(entries) })
      .returning(["id", "expires_at"])
      .executeTakeFirstOrThrow();
    return { token: row.id, expiresAt: row.expires_at.toISOString() };
  }

  /** Undo: the snapshot's previous values, once, within 10 minutes, only on the caller's own locations. */
  private async restore(p: Principal, token: string): Promise<ActionOutcome> {
    return this.db.transaction().execute(async (trx) => {
      const snap = await trx
        .selectFrom("undo_snapshots")
        .select(["id", "entries"])
        .where("id", "=", token)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("used_at", "is", null)
        .where("expires_at", ">", sql<Date>`now()`)
        .forUpdate()
        .executeTakeFirst();
      if (!snap) throw notFound("Undo");
      await trx.updateTable("undo_snapshots").set({ used_at: sql<Date>`now()` }).where("id", "=", snap.id).execute();
      const scope = await scopeOf(trx, p);
      // Flag changes record their changes before the moves take thread locks: all thread locks first (lock order).
      for (const m of [...scope.mailboxIds].sort()) await lockThreads(trx, m);
      const flagEntries = snap.entries.filter((e): e is UndoFlagEntry => e.kind === undefined || e.kind === "flag");
      const moveEntries = snap.entries.filter((e): e is UndoMoveEntry => e.kind === "move");
      const snoozeEntries = snap.entries.filter((e): e is UndoSnoozeEntry => e.kind === "snooze");
      // Own folders only, and only while the folder still has the snapshot's UIDVALIDITY (after a reset the UID names
      // another message).
      const folders = flagEntries.length && scope.mailboxIds.length
        ? await trx
            .selectFrom("folders")
            .select(["id", "mailbox_id", "uidvalidity"])
            .where("tenant_id", "=", p.tenantId)
            .where("mailbox_id", "in", scope.mailboxIds)
            .where("id", "in", [...new Set(flagEntries.map((e) => e.folderId))])
            .execute()
        : [];
      const own = new Map(folders.map((f) => [f.id, f]));
      const changes: FlagChange[] = flagEntries
        .filter((e) => own.get(e.folderId)?.uidvalidity === e.uidvalidity)
        .map((e) => ({ folderId: e.folderId, uid: e.uid, flag: e.flag, value: e.value }));
      const result = await applyLocalFlagChanges(trx, p.tenantId, changes);
      await this.enqueue(trx, p, result.applied.map((a) => a.mailboxId));
      const movedBack = await this.restoreMoves(trx, p, scope.mailboxIds, moveEntries);
      const resnoozed = await this.restoreSnoozes(trx, p, scope.mailboxIds, snoozeEntries);
      const messageIds = [...new Set([...result.messageIds, ...movedBack])];
      const threads = messageIds.length
        ? (await trx.selectFrom("messages").select("thread_id").distinct().where("id", "in", messageIds).where("thread_id", "is not", null).execute()).map((r) => r.thread_id!)
        : [];
      return { threadIds: [...new Set([...threads, ...resnoozed])], messageIds, undo: null };
    });
  }

  /**
   * Snooze (TASK-059, ADR-078): `until` set = hidden from the Inbox until then (the worker wakes it); null = unsnooze, back
   * in the Inbox now and on top (`woke_at`). Local only: nothing changes on the IMAP server, so other clients still show
   * the conversation in their Inbox. Threads already in that state are left alone (no change, no undo entry).
   */
  private async snooze(p: Principal, threadIds: string[], until: Date | null): Promise<ActionOutcome> {
    // Every id must be the caller's (404 otherwise), as for the other actions.
    const targets = await this.messagesOf(p, { threadIds });
    const mailboxIds = [...new Set(targets.map((t) => t.mailboxId))].sort();
    return this.db.transaction().execute(async (trx) => {
      for (const m of mailboxIds) await lockThreads(trx, m);
      const changed = await setSnooze(trx, p.tenantId, threadIds, until, until ? null : new Date());
      for (const m of mailboxIds) {
        const mine = changed.filter((c) => c.mailboxId === m).map((c) => c.threadId);
        if (mine.length) await recordMailChanges(trx, { tenantId: p.tenantId, mailboxId: m }, { threadUpserts: mine });
      }
      const undo = await this.snapshot(trx, p, changed.map((c) => c.undo));
      return { threadIds, messageIds: [], undo };
    });
  }

  /** Undo of snoozes: each thread's snooze columns as they were before the action. Own threads only. */
  private async restoreSnoozes(trx: Kysely<Database>, p: Principal, mailboxIds: string[], entries: UndoSnoozeEntry[]): Promise<string[]> {
    if (!entries.length || !mailboxIds.length) return [];
    const own = await trx
      .selectFrom("threads")
      .select(["id", "mailbox_id"])
      .where("tenant_id", "=", p.tenantId)
      .where("mailbox_id", "in", mailboxIds)
      .where("id", "in", entries.map((e) => e.threadId))
      .execute();
    const mailboxOf = new Map(own.map((t) => [t.id, t.mailbox_id]));
    const done: string[] = [];
    for (const e of entries) {
      if (!mailboxOf.has(e.threadId)) continue;
      await trx
        .updateTable("threads")
        .set({ snoozed_until: e.snoozedUntil, snoozed_at: e.snoozedAt, woke_at: e.wokeAt })
        .where("id", "=", e.threadId)
        .where("tenant_id", "=", p.tenantId)
        .execute();
      done.push(e.threadId);
    }
    for (const m of [...new Set(done.map((id) => mailboxOf.get(id)!))].sort()) {
      await recordMailChanges(trx, { tenantId: p.tenantId, mailboxId: m }, { threadUpserts: done.filter((id) => mailboxOf.get(id) === m) });
    }
    return done;
  }

  /**
   * Undo of a move: each message's location(s) in the folder the action put it in go back to where it was. Before the
   * write-back this cancels the pending move (the worker sends nothing); after it, it is a new move. Own folders only.
   */
  private async restoreMoves(trx: Kysely<Database>, p: Principal, mailboxIds: string[], entries: UndoMoveEntry[]): Promise<string[]> {
    if (!entries.length || !mailboxIds.length) return [];
    const folders = await trx
      .selectFrom("folders")
      .select(["id", "mailbox_id"])
      .where("tenant_id", "=", p.tenantId)
      .where("mailbox_id", "in", mailboxIds)
      .where("missing_since", "is", null)
      .where("selectable", "=", true)
      .where("id", "in", [...new Set(entries.flatMap((e) => [e.fromFolderId, e.toFolderId]))])
      .execute();
    const mailboxOf = new Map(folders.map((f) => [f.id, f.mailbox_id]));
    const valid = entries.filter((e) => mailboxOf.has(e.fromFolderId) && mailboxOf.get(e.fromFolderId) === mailboxOf.get(e.toFolderId));
    if (!valid.length) return [];
    const mailboxes = [...new Set(valid.map((e) => mailboxOf.get(e.fromFolderId)!))].sort();
    for (const m of mailboxes) await lockThreads(trx, m);
    const locations = await trx
      .selectFrom("message_locations")
      .select(["folder_id", "uid", "message_id"])
      .where("tenant_id", "=", p.tenantId)
      .where("message_id", "in", [...new Set(valid.map((e) => e.messageId))])
      .where("folder_id", "in", [...new Set(valid.map((e) => e.fromFolderId))])
      .execute();
    const out: string[] = [];
    for (const m of mailboxes) {
      const list: LocalMove[] = [];
      for (const e of valid.filter((x) => mailboxOf.get(x.fromFolderId) === m)) {
        // Exactly the copy the action moved (review round 1: not another copy that was already there): its placeholder,
        // or, once the worker gave it its real UID, the newest location of the message in that folder (a moved message
        // gets a UID above every older one).
        const here = locations.filter((x) => x.message_id === e.messageId && x.folder_id === e.fromFolderId);
        const exact = here.find((x) => String(x.uid) === e.uid);
        const pick = exact ?? here.filter((x) => !isLocalUid(x.uid)).sort((a, b) => (BigInt(b.uid) > BigInt(a.uid) ? 1 : -1))[0];
        if (pick) list.push({ folderId: pick.folder_id, uid: String(pick.uid), toFolderId: e.toFolderId });
      }
      const done = await applyLocalMoves(trx, { tenantId: p.tenantId, mailboxId: m }, list);
      if (done.length) await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId: m, kind: WRITEBACK_MOVES, payload: {}, dedupeKey: `moves:${m}` });
      out.push(...done.map((d) => d.messageId));
    }
    return out;
  }
}

/** The wake time of a snooze request: 400 when it is missing, not in the future or too far ahead. */
function snoozeTime(until: string | undefined): Date {
  if (until === undefined) throw new ApiException("validation_failed", "until is required for snooze", [{ field: "until", issue: "required" }]);
  const at = new Date(until);
  if (Number.isNaN(at.getTime())) throw new ApiException("validation_failed", "until is not a date", [{ field: "until", issue: "invalid" }]);
  if (at.getTime() <= Date.now()) throw new ApiException("validation_failed", "until must be in the future", [{ field: "until", issue: "in_past" }]);
  if (at.getTime() > Date.now() + SNOOZE_MAX_DAYS * 86_400_000) throw new ApiException("validation_failed", "until is too far ahead", [{ field: "until", issue: "too_far" }]);
  return at;
}

/**
 * Sets the snooze of these threads (caller's thread locks held): `until` null clears it, and `wokeAt` (when given) becomes
 * the Inbox sort time. Only threads whose snooze changes are touched; each comes back with its previous state as an undo
 * entry.
 */
async function setSnooze(trx: Kysely<Database>, tenantId: string, threadIds: string[], until: Date | null, wokeAt: Date | null): Promise<{ threadId: string; mailboxId: string; undo: UndoSnoozeEntry }[]> {
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const rows = await trx
    .selectFrom("threads")
    .select(["id", "mailbox_id", "snoozed_until", "snoozed_at", "woke_at"])
    .where("tenant_id", "=", tenantId)
    .where("id", "in", threadIds)
    .where(until ? sql<boolean>`snoozed_until is distinct from ${until}::timestamptz` : sql<boolean>`snoozed_until is not null`)
    .orderBy("id")
    .forUpdate()
    .execute();
  if (!rows.length) return [];
  await trx
    .updateTable("threads")
    .set(until ? { snoozed_until: until, snoozed_at: sql<Date>`now()` } : { snoozed_until: null, snoozed_at: null, ...(wokeAt ? { woke_at: wokeAt } : {}) })
    .where("tenant_id", "=", tenantId)
    .where("id", "in", rows.map((r) => r.id))
    .execute();
  return rows.map((r) => ({ threadId: r.id, mailboxId: r.mailbox_id, undo: { kind: "snooze", threadId: r.id, snoozedUntil: iso(r.snoozed_until), snoozedAt: iso(r.snoozed_at), wokeAt: iso(r.woke_at) } }));
}

function latestPerThread(targets: Target[]): Target[] {
  const best = new Map<string, Target>();
  for (const t of targets) {
    const b = best.get(t.threadId);
    if (!b || t.receivedAt > b.receivedAt || (t.receivedAt.getTime() === b.receivedAt.getTime() && t.messageId > b.messageId)) best.set(t.threadId, t);
  }
  return [...best.values()];
}

/**
 * The flag changes of a view action on these threads of one mailbox: read = every unread copy of every message the cache
 * had at the cutoff; unread = every read copy of each thread's latest such message (Gmail, as `onThreads`). Copies in a
 * missing folder are left alone (as for ids).
 */
async function viewActionChanges(trx: Kysely<Database>, tenantId: string, mailboxId: string, threadIds: string[], action: ViewAction, cutoff: Date): Promise<FlagChange[]> {
  const value = action === "markRead";
  const rows = await sql<{ folder_id: string; uid: string }>`
    with mine as (
      select m.id, m.thread_id, m.received_at from messages m
      where m.tenant_id = ${tenantId} and m.mailbox_id = ${mailboxId} and m.thread_id = any(${threadIds}::uuid[])
        and exists (select 1 from message_locations l0 where l0.message_id = m.id and l0.created_at <= ${cutoff})
    ), chosen as (
      ${value ? sql`select id from mine` : sql`select distinct on (thread_id) id from mine order by thread_id, received_at desc, id desc`}
    )
    select l.folder_id, l.uid::text as uid
    from chosen c join message_locations l on l.message_id = c.id join folders f on f.id = l.folder_id
    where l.tenant_id = ${tenantId} and f.mailbox_id = ${mailboxId} and f.missing_since is null
      and l.created_at <= ${cutoff} and l.seen is distinct from ${value}
    order by l.folder_id, l.uid`.execute(trx);
  return rows.rows.map((r) => ({ folderId: r.folder_id, uid: r.uid, flag: "\\Seen" as const, value }));
}
