import { sql, type Kysely } from "kysely";
import { enqueueMailJob } from "./mail-jobs.js";
import { applyLocalFlagChanges, lockThreads, recordMailChanges, type FlagChange, type MailboxRef } from "./mail-state.js";
import { applyLocalMoves, type LocalMove } from "./moves.js";
import { ensureRoleFolder, type CreatableRole } from "./role-folders.js";
import type { Insertable } from "kysely";
import type { Database, MailRuleQueueTable, RuleMove } from "./schema.js";

// Rules (filters) and blocked senders (TASK-060, ADR-079). One engine for the worker (new Inbox mail) and the api
// ("also apply to existing mail in the Inbox"): `queueRuleDecisions` decides what happens to each message and writes a
// `mail_rule_queue` row; `applyRuleQueue` applies the rows through the same local move / flag write-back as a user's own
// action (the worker then writes them to IMAP, so other clients see them) and deletes them. A message is decided once
// (the queue's key) and only when its row is created in the Inbox; actions never move mail into the Inbox, so a rule can
// never trigger itself or another rule. Mail from any of the user's own addresses and drafts are never touched.

/** Job that applies queued decisions (database only; the move and flag jobs it queues do the IMAP part). */
export const RULES_APPLY = "rules.apply";
/** Queue rows applied per transaction. */
export const RULE_APPLY_BATCH = 200;
/** "Apply to existing mail": at most this many of the newest Inbox messages per mailbox. */
export const RULE_BACKFILL_LIMIT = 1000;

export interface RuleConditions {
  from: string | null;
  to: string | null;
  subject: string | null;
  hasAttachment: boolean;
}

export interface RuleActions {
  markRead: boolean;
  star: boolean;
  moveTo: RuleMove | null;
  folderId: string | null;
}

export interface EngineRule extends RuleConditions, RuleActions {
  id: string;
}

export interface BlockEntry {
  kind: "address" | "domain";
  value: string;
}

interface Address {
  name?: string | null;
  address?: string | null;
}

/** What a rule can look at: the envelope only (no body is fetched before rules run). */
export interface MessageFacts {
  from: readonly Address[];
  to: readonly Address[];
  cc: readonly Address[];
  subject: string | null;
  hasAttachments: boolean;
}

export interface RuleDecision extends RuleActions {
  reason: "rule" | "blocked";
}

const fold = (s: string) => s.normalize("NFC").toLowerCase();
/** `Name <address>` of each entry, folded, so "contains" matches a name, an address or a domain ("@example.com"). */
const addressText = (list: readonly Address[]) => list.map((a) => fold(`${a.name ?? ""} <${a.address ?? ""}>`));
const contains = (haystacks: string[], needle: string) => {
  const n = fold(needle.trim());
  return n.length > 0 && haystacks.some((h) => h.includes(n));
};

/** All-of: every condition that is set must match; a rule without a condition matches nothing. */
export function ruleMatches(rule: RuleConditions, msg: MessageFacts): boolean {
  if (rule.from === null && rule.to === null && rule.subject === null && !rule.hasAttachment) return false;
  if (rule.from !== null && !contains(addressText(msg.from), rule.from)) return false;
  if (rule.to !== null && !contains(addressText([...msg.to, ...msg.cc]), rule.to)) return false;
  if (rule.subject !== null && !contains([fold(msg.subject ?? "")], rule.subject)) return false;
  if (rule.hasAttachment && !msg.hasAttachments) return false;
  return true;
}

/** The sender's address (the first From address, lower case) or null. */
export function senderOf(msg: Pick<MessageFacts, "from">): string | null {
  const a = msg.from[0]?.address?.trim().toLowerCase();
  return a && a.includes("@") ? a : null;
}

/** The domain part of an address, lower case. */
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();

/** Blocked when the address is listed, or its domain (or a parent domain: `mail.example.com` under `example.com`). */
export function isBlocked(blocks: readonly BlockEntry[], sender: string | null): boolean {
  if (!sender) return false;
  const domain = domainOf(sender);
  return blocks.some((b) => (b.kind === "address" ? b.value === sender : domain === b.value || domain.endsWith(`.${b.value}`)));
}

/**
 * The decision for one message, or null to leave it alone. The user's own addresses never get one (a rule never acts on
 * mail the user sends, and an own address is never blocked, whatever the list says). A blocked sender goes to Spam and
 * no rule runs. Otherwise every matching rule in order adds its flags; the first matching rule with a move decides the
 * move (a folder rule whose folder is gone has no move).
 */
export function decide(rules: readonly EngineRule[], blocks: readonly BlockEntry[], msg: MessageFacts, self: ReadonlySet<string>): RuleDecision | null {
  const sender = senderOf(msg);
  if (sender && self.has(sender)) return null;
  if (isBlocked(blocks, sender)) return { reason: "blocked", markRead: false, star: false, moveTo: "junk", folderId: null };
  let d: RuleDecision | null = null;
  for (const r of rules) {
    if (!ruleMatches(r, msg)) continue;
    d ??= { reason: "rule", markRead: false, star: false, moveTo: null, folderId: null };
    d.markRead ||= r.markRead;
    d.star ||= r.star;
    if (d.moveTo === null && r.moveTo !== null && (r.moveTo !== "folder" || r.folderId !== null)) {
      d.moveTo = r.moveTo;
      d.folderId = r.moveTo === "folder" ? r.folderId : null;
    }
  }
  return d && (d.markRead || d.star || d.moveTo !== null) ? d : null;
}

/** The user's own addresses (every mailbox of the user), lower case. */
async function ownAddresses(trx: Kysely<Database>, tenantId: string, userId: string): Promise<Set<string>> {
  const rows = await trx.selectFrom("mailboxes").select("address").where("tenant_id", "=", tenantId).where("user_id", "=", userId).execute();
  return new Set(rows.map((r) => r.address.trim().toLowerCase()));
}

/** The user's rules that apply to a mailbox, in order (`onlyRuleId`: that one rule, enabled or not). */
async function rulesFor(trx: Kysely<Database>, tenantId: string, userId: string, mailboxId: string, onlyRuleId?: string): Promise<EngineRule[]> {
  let q = trx
    .selectFrom("mail_rules")
    .selectAll()
    .where("tenant_id", "=", tenantId)
    .where("user_id", "=", userId)
    .where((eb) => eb.or([eb("mailbox_id", "is", null), eb("mailbox_id", "=", mailboxId)]));
  q = onlyRuleId ? q.where("id", "=", onlyRuleId) : q.where("enabled", "=", true);
  const rows = await q.orderBy("position").orderBy("id").execute();
  return rows.map((r) => ({
    id: r.id,
    from: r.from_contains,
    to: r.to_contains,
    subject: r.subject_contains,
    hasAttachment: r.has_attachment,
    markRead: r.mark_read,
    star: r.star,
    moveTo: r.move_to,
    folderId: r.folder_id,
  }));
}

export interface QueuedDecisions {
  /** Messages a decision was queued for. */
  queued: string[];
  /** Of those, the ones that leave the Inbox or are marked read: no "new mail" notification for them. */
  quiet: string[];
  /** Of those, the ones that go to Spam or Trash: no automatic reply for them (TASK-083). */
  away: string[];
}

/**
 * Decides the given messages of a mailbox and queues the decisions (`on conflict do nothing`: a message already queued
 * keeps its first decision). Runs in the caller's transaction: the worker calls it in the transaction that creates the
 * messages' rows in the Inbox. `onlyRuleId` (apply a new rule to existing mail): only that rule, no block list.
 */
export async function queueRuleDecisions(trx: Kysely<Database>, mailbox: MailboxRef, messageIds: readonly string[], options: { onlyRuleId?: string } = {}): Promise<QueuedDecisions> {
  const none: QueuedDecisions = { queued: [], quiet: [], away: [] };
  if (!messageIds.length) return none;
  const owner = await trx
    .selectFrom("mailboxes")
    .select(["user_id", "status"])
    .where("tenant_id", "=", mailbox.tenantId)
    .where("id", "=", mailbox.mailboxId)
    .executeTakeFirst();
  if (!owner || owner.status === "removing") return none;
  const rules = await rulesFor(trx, mailbox.tenantId, owner.user_id, mailbox.mailboxId, options.onlyRuleId);
  const blocks: BlockEntry[] = options.onlyRuleId
    ? []
    : await trx.selectFrom("blocked_senders").select(["kind", "value"]).where("tenant_id", "=", mailbox.tenantId).where("user_id", "=", owner.user_id).execute();
  if (!rules.length && !blocks.length) return none;
  const self = await ownAddresses(trx, mailbox.tenantId, owner.user_id);
  const messages = await trx
    .selectFrom("messages")
    .select(["id", "from_addrs", "to_addrs", "cc_addrs", "subject", "has_attachments", "draft"])
    .where("tenant_id", "=", mailbox.tenantId)
    .where("mailbox_id", "=", mailbox.mailboxId)
    .where("id", "in", [...messageIds])
    .orderBy("id")
    .execute();
  const rows: (Insertable<MailRuleQueueTable> & { mark_read: boolean })[] = [];
  for (const m of messages) {
    if (m.draft) continue;
    const d = decide(rules, blocks, { from: m.from_addrs ?? [], to: m.to_addrs ?? [], cc: m.cc_addrs ?? [], subject: m.subject, hasAttachments: m.has_attachments }, self);
    if (!d) continue;
    rows.push({ message_id: m.id, tenant_id: mailbox.tenantId, mailbox_id: mailbox.mailboxId, reason: d.reason, mark_read: d.markRead, star: d.star, move_to: d.moveTo, folder_id: d.folderId });
  }
  if (!rows.length) return none;
  const inserted = await trx
    .insertInto("mail_rule_queue")
    .values(rows)
    .onConflict((oc) => oc.column("message_id").doNothing())
    .returning("message_id")
    .execute();
  const done = new Set(inserted.map((r) => r.message_id));
  const quiet = rows.filter((r) => done.has(r.message_id) && (r.move_to !== null || r.mark_read)).map((r) => r.message_id);
  const away = rows.filter((r) => done.has(r.message_id) && (r.move_to === "junk" || r.move_to === "trash")).map((r) => r.message_id);
  return { queued: [...done], quiet, away };
}

/**
 * Queues the newest Inbox messages of a mailbox (at most `RULE_BACKFILL_LIMIT`) for one rule and the job that applies
 * them. The api calls it when a rule is created with "also apply to existing mail in the Inbox".
 */
export async function queueRuleBackfill(trx: Kysely<Database>, mailbox: MailboxRef, ruleId: string, limit = RULE_BACKFILL_LIMIT): Promise<number> {
  const rows = await trx
    .selectFrom("message_locations as l")
    .innerJoin("folders as f", "f.id", "l.folder_id")
    .innerJoin("messages as m", "m.id", "l.message_id")
    .select(["m.id"])
    .distinct()
    .select("m.received_at")
    .where("l.tenant_id", "=", mailbox.tenantId)
    .where("f.mailbox_id", "=", mailbox.mailboxId)
    .where("f.special_use", "=", "inbox")
    .where("f.missing_since", "is", null)
    .orderBy("m.received_at", "desc")
    .orderBy("m.id", "desc")
    .limit(limit)
    .execute();
  const { queued } = await queueRuleDecisions(
    trx,
    mailbox,
    rows.map((r) => r.id),
    { onlyRuleId: ruleId },
  );
  if (queued.length) await enqueueMailJob(trx, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: RULES_APPLY, payload: {}, dedupeKey: `rules:${mailbox.mailboxId}` });
  return queued.length;
}

export interface RuleApplyResult {
  /** Queue rows taken. */
  taken: number;
  moved: number;
  flagged: number;
  /** Rows dropped without an action: the message is no longer in the Inbox, or the target cannot be used. */
  skipped: number;
}

const ROLE_OF: Record<Exclude<RuleMove, "folder">, CreatableRole> = { archive: "archive", junk: "junk", trash: "trash" };

/**
 * Applies up to `limit` queued decisions of a mailbox in one transaction: flags on every location of the message, then
 * the move of its Inbox location(s), both local at once with their IMAP write-back queued (`writeback.flags`,
 * `writeback.moves`), exactly as the api applies a user's action. A message no longer in the Inbox (the user or another
 * client moved it) gets nothing. A missing Archive / Spam / Trash is created as for a user's action (ADR-044); a target
 * that cannot be used (refused, gone, another mailbox's) only skips the move. The rows taken are deleted either way.
 */
export async function applyRuleQueue(db: Kysely<Database>, mailbox: MailboxRef, limit = RULE_APPLY_BATCH): Promise<RuleApplyResult> {
  return db.transaction().execute(async (trx) => {
    const result: RuleApplyResult = { taken: 0, moved: 0, flagged: 0, skipped: 0 };
    const queue = await trx
      .selectFrom("mail_rule_queue")
      .selectAll()
      .where("tenant_id", "=", mailbox.tenantId)
      .where("mailbox_id", "=", mailbox.mailboxId)
      .orderBy("created_at")
      .orderBy("message_id")
      .limit(limit)
      .forUpdate()
      .skipLocked()
      .execute();
    if (!queue.length) return result;
    result.taken = queue.length;
    const removeTaken = () => trx.deleteFrom("mail_rule_queue").where("message_id", "in", queue.map((q) => q.message_id)).execute();
    const status = await trx.selectFrom("mailboxes").select("status").where("id", "=", mailbox.mailboxId).executeTakeFirst();
    if (!status || status.status === "removing") {
      await removeTaken();
      result.skipped = queue.length;
      return result;
    }
    // Targets first (the folders lock comes before the thread lock, as in the api's moves).
    const target = new Map<string, string>(); // move key → folder id
    const created = new Map<string, boolean>(); // folder id → inserted here
    for (const role of [...new Set(queue.map((q) => q.move_to).filter((m): m is Exclude<RuleMove, "folder"> => m !== null && m !== "folder"))].sort()) {
      const found = await ensureRoleFolder(trx, mailbox, ROLE_OF[role]);
      if (found.kind !== "folder") continue;
      target.set(role, found.folderId);
      if (found.changed) created.set(found.folderId, found.inserted);
    }
    const folderIds = [...new Set(queue.map((q) => q.folder_id).filter((f): f is string => f !== null))];
    if (folderIds.length) {
      const usable = await trx
        .selectFrom("folders")
        .select("id")
        .where("tenant_id", "=", mailbox.tenantId)
        .where("mailbox_id", "=", mailbox.mailboxId)
        .where("id", "in", folderIds)
        .where("selectable", "=", true)
        .where("missing_since", "is", null)
        .where((eb) => eb.or([eb("special_use", "is", null), eb("special_use", "not in", ["inbox", "drafts", "sent"])]))
        .execute();
      for (const f of usable) target.set(`folder:${f.id}`, f.id);
    }
    await lockThreads(trx, mailbox.mailboxId);
    const locations = await trx
      .selectFrom("message_locations as l")
      .innerJoin("folders as f", "f.id", "l.folder_id")
      .select(["l.message_id", "l.folder_id", sql<string>`l.uid::text`.as("uid"), "f.special_use", "f.special_use_secondary"])
      .where("l.tenant_id", "=", mailbox.tenantId)
      .where("f.mailbox_id", "=", mailbox.mailboxId)
      .where("f.missing_since", "is", null)
      .where("l.message_id", "in", queue.map((q) => q.message_id))
      .execute();
    const inInbox = (messageId: string) => locations.filter((l) => l.message_id === messageId && l.special_use === "inbox" && !l.special_use_secondary);
    const flags: FlagChange[] = [];
    const moves: LocalMove[] = [];
    for (const q of queue) {
      const inbox = inInbox(q.message_id);
      if (!inbox.length) {
        result.skipped++;
        continue;
      }
      const all = locations.filter((l) => l.message_id === q.message_id);
      if (q.mark_read) flags.push(...all.map((l) => ({ folderId: l.folder_id, uid: l.uid, flag: "\\Seen" as const, value: true })));
      if (q.star) flags.push(...all.map((l) => ({ folderId: l.folder_id, uid: l.uid, flag: "\\Flagged" as const, value: true })));
      const to = q.move_to === null ? undefined : target.get(q.move_to === "folder" ? `folder:${q.folder_id}` : q.move_to);
      if (to) moves.push(...inbox.filter((l) => l.folder_id !== to).map((l) => ({ folderId: l.folder_id, uid: l.uid, toFolderId: to })));
      else if (!q.mark_read && !q.star) result.skipped++;
    }
    // Flags first: a moved location changes its (folder, uid); pending flag changes follow it (on update cascade).
    if (flags.length) {
      const applied = await applyLocalFlagChanges(trx, mailbox.tenantId, flags);
      result.flagged = new Set(applied.applied.map((a) => a.messageId)).size;
      if (applied.applied.length) await enqueueMailJob(trx, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: "writeback.flags", payload: {}, dedupeKey: `flags:${mailbox.mailboxId}` });
    }
    const moved = moves.length ? await applyLocalMoves(trx, mailbox, moves) : [];
    result.moved = new Set(moved.map((m) => m.messageId)).size;
    if (moved.length) await enqueueMailJob(trx, { tenantId: mailbox.tenantId, mailboxId: mailbox.mailboxId, kind: "writeback.moves", payload: {}, dedupeKey: `moves:${mailbox.mailboxId}` });
    // A role folder made for this batch: in the clients' folder lists, or gone again when nothing moved into it.
    for (const [folderId, inserted] of created) {
      if (inserted && !moved.some((m) => m.toFolderId === folderId)) await trx.deleteFrom("folders").where("id", "=", folderId).execute();
      else await recordMailChanges(trx, mailbox, { labelUpserts: [folderId] });
    }
    await removeTaken();
    return result;
  });
}
