import { Inject, Injectable } from "@nestjs/common";
import { domainOf, queueRuleBackfill, sql, type Database, type Kysely, type MailRule, type RuleMove } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { MAX_BLOCKED, MAX_RULES, type BlockedSenderDto, type BlockSenderDto, type CreatedRuleDto, type CreateRuleDto, type RuleDto, type RuleInputDto, type RuleMoveDto } from "./rules.dto.js";

// Rules (filters) and blocked senders (TASK-060, ADR-079): the caller's own rows only; another user's id is "not
// found". The worker applies them to new Inbox mail (`@dt-mail/db` rules.ts). No condition text, address or domain is
// logged; the audit log holds ids.

const toDb = (m: RuleMoveDto | null): RuleMove | null => (m === "spam" ? "junk" : m);
const fromDb = (m: RuleMove | null): RuleMoveDto | null => (m === "junk" ? "spam" : m);
const invalid = (field: string, issue: string, message = "Invalid rule") => new ApiException("validation_failed", message, [{ field, issue }]);
const clean = (s: string | null) => {
  const t = s?.trim() ?? "";
  return t.length ? t : null;
};
/** A plain address: something@domain.tld, no spaces or angle brackets. */
const ADDRESS = /^[^\s@<>"(),;:]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

@Injectable()
export class RulesService {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async list(p: Principal): Promise<RuleDto[]> {
    const rows = await this.rows(this.db, p);
    return rows.map(dto);
  }

  async create(p: Principal, input: CreateRuleDto): Promise<CreatedRuleDto> {
    return this.db.transaction().execute(async (trx) => {
      await lockRules(trx, p);
      const values = await this.validate(trx, p, input);
      const { n, next } = await trx
        .selectFrom("mail_rules")
        .select([sql<string>`count(*)`.as("n"), sql<number>`coalesce(max(position) + 1, 0)`.as("next")])
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_RULES) throw invalid("rules", "too_many", "Too many rules");
      const row = await trx
        .insertInto("mail_rules")
        .values({ tenant_id: p.tenantId, user_id: p.userId, position: Number(next), ...values })
        .returning("id")
        .executeTakeFirstOrThrow();
      let queued = 0;
      if (input.applyToExisting) {
        const mailboxes = await this.mailboxesOf(trx, p, values.mailbox_id);
        for (const mailboxId of mailboxes) queued += await queueRuleBackfill(trx, { tenantId: p.tenantId, mailboxId }, row.id);
      }
      await audit(trx, p, "rule.created", row.id);
      const [created] = await this.rows(trx, p, row.id);
      return { ...dto(created!), queued };
    });
  }

  async update(p: Principal, id: string, input: RuleInputDto): Promise<RuleDto> {
    return this.db.transaction().execute(async (trx) => {
      await lockRules(trx, p);
      const values = await this.validate(trx, p, input);
      const row = await trx
        .updateTable("mail_rules")
        .set({ ...values, updated_at: sql`now()` })
        .where("id", "=", id)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .returning("id")
        .executeTakeFirst();
      if (!row) throw new ApiException("not_found", "Rule not found");
      await audit(trx, p, "rule.updated", id);
      const [updated] = await this.rows(trx, p, id);
      return dto(updated!);
    });
  }

  async remove(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx.deleteFrom("mail_rules").where("id", "=", id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).returning("id").executeTakeFirst();
      if (!row) throw new ApiException("not_found", "Rule not found");
      await audit(trx, p, "rule.deleted", id);
    });
  }

  /** The new order: exactly the caller's rule ids, each once. */
  async reorder(p: Principal, ids: string[]): Promise<RuleDto[]> {
    return this.db.transaction().execute(async (trx) => {
      await lockRules(trx, p);
      const mine = await trx.selectFrom("mail_rules").select("id").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
      const set = new Set(mine.map((r) => r.id));
      const given = new Set(ids.map((i) => i.toLowerCase()));
      if (given.size !== ids.length || given.size !== set.size || [...given].some((i) => !set.has(i))) throw invalid("ids", "mismatch", "The ids must be every rule of the caller, once");
      await sql`update mail_rules r set position = (v.pos - 1)::int, updated_at = now()
        from unnest(${[...given]}::uuid[]) with ordinality as v(id, pos)
        where r.id = v.id and r.tenant_id = ${p.tenantId} and r.user_id = ${p.userId}`.execute(trx);
      await audit(trx, p, "rule.reordered", `user:${p.userId}`);
      return (await this.rows(trx, p)).map(dto);
    });
  }

  async blocked(p: Principal): Promise<BlockedSenderDto[]> {
    const rows = await this.db
      .selectFrom("blocked_senders")
      .select(["id", "kind", "value", "created_at"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .orderBy("created_at", "desc")
      .orderBy("id")
      .execute();
    return rows.map(blockedDto);
  }

  /**
   * Blocks a sender (idempotent: an existing entry is returned unchanged). Never one of the caller's own addresses or
   * their domains: 400 `own_address` / `own_domain`.
   */
  async block(p: Principal, input: BlockSenderDto): Promise<BlockedSenderDto> {
    const address = input.address.trim().toLowerCase();
    if (address.length > 254 || !ADDRESS.test(address)) throw invalid("address", "invalid", "Not an address");
    const kind = input.wholeDomain ? ("domain" as const) : ("address" as const);
    const value = kind === "domain" ? domainOf(address) : address;
    return this.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`blocked:${p.userId}`}, 0))`.execute(trx);
      const own = await trx.selectFrom("mailboxes").select("address").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).execute();
      const ownAddresses = own.map((o) => o.address.trim().toLowerCase());
      if (ownAddresses.includes(address)) throw invalid("address", "own_address", "Your own address cannot be blocked");
      if (kind === "domain" && ownAddresses.some((a) => domainOf(a) === value || domainOf(a).endsWith(`.${value}`))) throw invalid("address", "own_domain", "Your own domain cannot be blocked");
      const existing = await trx.selectFrom("blocked_senders").select(["id", "kind", "value", "created_at"]).where("user_id", "=", p.userId).where("kind", "=", kind).where("value", "=", value).executeTakeFirst();
      if (existing) return blockedDto(existing);
      const { n } = await trx.selectFrom("blocked_senders").select(sql<string>`count(*)`.as("n")).where("user_id", "=", p.userId).executeTakeFirstOrThrow();
      if (Number(n) >= MAX_BLOCKED) throw invalid("address", "too_many", "Too many blocked senders");
      const row = await trx
        .insertInto("blocked_senders")
        .values({ tenant_id: p.tenantId, user_id: p.userId, kind, value })
        .returning(["id", "kind", "value", "created_at"])
        .executeTakeFirstOrThrow();
      await audit(trx, p, "sender.blocked", row.id);
      return blockedDto(row);
    });
  }

  async unblock(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx.deleteFrom("blocked_senders").where("id", "=", id).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).returning("id").executeTakeFirst();
      if (!row) throw new ApiException("not_found", "Blocked sender not found");
      await audit(trx, p, "sender.unblocked", id);
    });
  }

  /** Columns of a valid input, or 400 with the field and issue. */
  private async validate(trx: Kysely<Database>, p: Principal, input: RuleInputDto) {
    const from = clean(input.conditions.from);
    const to = clean(input.conditions.to);
    const subject = clean(input.conditions.subject);
    const { hasAttachment } = input.conditions;
    if (from === null && to === null && subject === null && !hasAttachment) throw invalid("conditions", "required", "A rule needs at least one condition");
    const { markRead, star, moveTo } = input.actions;
    if (!markRead && !star && moveTo === null) throw invalid("actions", "required", "A rule needs at least one action");
    if (input.mailboxId !== null) {
      const mailbox = await trx
        .selectFrom("mailboxes")
        .select("id")
        .where("id", "=", input.mailboxId)
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .where("status", "<>", "removing")
        .executeTakeFirst();
      if (!mailbox) throw invalid("mailboxId", "unknown", "Unknown mailbox");
    }
    let folderId: string | null = null;
    if (moveTo === "folder") {
      if (input.mailboxId === null) throw invalid("mailboxId", "required_for_folder", "A folder rule is for one mailbox");
      if (input.actions.folderId === null) throw invalid("actions.folderId", "required", "folderId is required for a folder move");
      const folder = await trx
        .selectFrom("folders")
        .select("id")
        .where("id", "=", input.actions.folderId)
        .where("tenant_id", "=", p.tenantId)
        .where("mailbox_id", "=", input.mailboxId)
        .where("selectable", "=", true)
        .where("missing_since", "is", null)
        .where((eb) => eb.or([eb("special_use", "is", null), eb("special_use", "not in", ["inbox", "drafts", "sent"])]))
        .executeTakeFirst();
      if (!folder) throw invalid("actions.folderId", "unknown", "Unknown folder");
      folderId = folder.id;
    } else if (input.actions.folderId !== null) throw invalid("actions.folderId", "not_allowed", "folderId is only taken with a folder move");
    return {
      mailbox_id: input.mailboxId,
      enabled: input.enabled,
      from_contains: from,
      to_contains: to,
      subject_contains: subject,
      has_attachment: hasAttachment,
      mark_read: markRead,
      star,
      move_to: toDb(moveTo),
      folder_id: folderId,
    };
  }

  private async mailboxesOf(trx: Kysely<Database>, p: Principal, mailboxId: string | null): Promise<string[]> {
    let q = trx.selectFrom("mailboxes").select("id").where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("status", "<>", "removing");
    if (mailboxId !== null) q = q.where("id", "=", mailboxId);
    return (await q.orderBy("id").execute()).map((r) => r.id);
  }

  private async rows(db: Kysely<Database>, p: Principal, id?: string) {
    let q = db
      .selectFrom("mail_rules as r")
      .leftJoin("folders as f", "f.id", "r.folder_id")
      .selectAll("r")
      .select(sql<boolean>`r.move_to = 'folder' and (f.id is null or f.missing_since is not null)`.as("folder_missing"))
      .where("r.tenant_id", "=", p.tenantId)
      .where("r.user_id", "=", p.userId);
    if (id) q = q.where("r.id", "=", id);
    return q.orderBy("r.position").orderBy("r.id").execute();
  }
}

const lockRules = (trx: Kysely<Database>, p: Principal) => sql`select pg_advisory_xact_lock(hashtextextended(${`rules:${p.userId}`}, 0))`.execute(trx);

const audit = (trx: Kysely<Database>, p: Principal, action: string, id: string) =>
  trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action, target: id.includes(":") ? id : `${action.split(".")[0]}:${id}` }).execute();

const iso = (d: Date) => d.toISOString();

function dto(r: MailRule & { folder_missing: boolean | null }): RuleDto {
  return {
    id: r.id,
    mailboxId: r.mailbox_id,
    enabled: r.enabled,
    position: r.position,
    conditions: { from: r.from_contains, to: r.to_contains, subject: r.subject_contains, hasAttachment: r.has_attachment },
    actions: { markRead: r.mark_read, star: r.star, moveTo: fromDb(r.move_to), folderId: r.folder_id },
    folderMissing: r.folder_missing === true,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

const blockedDto = (r: { id: string; kind: "address" | "domain"; value: string; created_at: Date }): BlockedSenderDto => ({ id: r.id, kind: r.kind, value: r.value, createdAt: iso(r.created_at) });
