import { Inject, Injectable } from "@nestjs/common";
import { applyLocalFlagChanges, enqueueMailJob, sql, type Database, type FlagChange, type Kysely, type UndoEntry, type WritableFlag } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { MessageAction, ThreadAction } from "./actions.dto.js";
import { notFound, scopeOf } from "./mail.queries.js";

// Thread and message actions (TASK-013-1, ADR-030): the change is local at once (the response already shows it), the
// IMAP write-back is a `writeback.flags` mail job of the mailbox (worker, same per-mailbox lock as the sync), and the
// previous state is kept as a single-use undo snapshot. Moves come with TASK-013-2.

export const WRITEBACK_FLAGS = "writeback.flags";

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

  async onThreads(p: Principal, action: ThreadAction, threadIds: string[] | undefined, undoToken: string | undefined): Promise<ActionOutcome> {
    if (action === "restore") return this.restore(p, undoToken!);
    if (!isFlagAction(action)) throw new ApiException("validation_failed", "This action is not available yet", [{ field: "action", issue: "not_supported" }]);
    if (!threadIds?.length) throw new ApiException("validation_failed", "threadIds is required", [{ field: "threadIds", issue: "required" }]);
    const targets = await this.messagesOf(p, { threadIds });
    // Gmail's rules: "unread" and "star" act on the latest message of the conversation, read/unstar on all of them.
    const chosen = action === "markUnread" || action === "star" ? latestPerThread(targets) : targets;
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
            .select(["l.folder_id", "l.uid"])
            .where("l.tenant_id", "=", p.tenantId)
            .where("l.message_id", "in", targets.map((t) => t.messageId))
            .where("f.missing_since", "is", null)
            .execute()
        : [];
      const changes: FlagChange[] = locations.map((l) => ({ folderId: l.folder_id, uid: String(l.uid), flag, value }));
      const result = await applyLocalFlagChanges(trx, p.tenantId, changes);
      const undo = await this.finish(trx, p, result.applied);
      return { threadIds, messageIds: targets.map((t) => t.messageId), undo };
    });
  }

  /** Write-back jobs per mailbox (debounced: one queued job per mailbox carries all its pending flags) and the snapshot. */
  private async finish(trx: Kysely<Database>, p: Principal, applied: { folderId: string; uid: string; flag: WritableFlag; previous: boolean; mailboxId: string }[], snapshot = true) {
    for (const mailboxId of [...new Set(applied.map((a) => a.mailboxId))].sort()) {
      await enqueueMailJob(trx, { tenantId: p.tenantId, mailboxId, kind: WRITEBACK_FLAGS, payload: {}, dedupeKey: `flags:${mailboxId}` });
    }
    if (!snapshot || !applied.length) return null;
    const entries: UndoEntry[] = applied.map((a) => ({ folderId: a.folderId, uid: a.uid, flag: a.flag, value: a.previous }));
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
      const own = snap.entries.length && scope.mailboxIds.length
        ? new Set(
            (await trx.selectFrom("folders").select("id").where("tenant_id", "=", p.tenantId).where("mailbox_id", "in", scope.mailboxIds).where("id", "in", [...new Set(snap.entries.map((e) => e.folderId))]).execute()).map((f) => f.id),
          )
        : new Set<string>();
      const changes = snap.entries.filter((e) => own.has(e.folderId));
      const result = await applyLocalFlagChanges(trx, p.tenantId, changes);
      await this.finish(trx, p, result.applied, false);
      const threads = result.messageIds.length
        ? (await trx.selectFrom("messages").select("thread_id").distinct().where("id", "in", result.messageIds).where("thread_id", "is not", null).execute()).map((r) => r.thread_id!)
        : [];
      return { threadIds: threads, messageIds: result.messageIds, undo: null };
    });
  }
}

function latestPerThread(targets: Target[]): Target[] {
  const best = new Map<string, Target>();
  for (const t of targets) {
    const b = best.get(t.threadId);
    if (!b || t.receivedAt > b.receivedAt || (t.receivedAt.getTime() === b.receivedAt.getTime() && t.messageId > b.messageId)) best.set(t.threadId, t);
  }
  return [...best.values()];
}
