import { Inject, Injectable, Logger } from "@nestjs/common";
import { recordChange, sql, type Database, type Kysely, type UnsubscribeVia } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { DraftsService } from "../drafts/drafts.service.js";
import { OutboxService } from "../drafts/outbox.service.js";
import { scopeOf } from "../mail/mail.queries.js";
import { KeyedLimiter } from "../media/limiter.js";
import { parseUnsubscribeMailto } from "./mailto.js";
import { OWN_COPY, UNSUBSCRIBE_COLUMNS, unsubscribeOf } from "./offer.js";
import { ONE_CLICK_POLICY, OneClickError, postOneClick, type OneClickPolicy } from "./one-click.js";
import type { UnsubscribeResultDto } from "./unsubscribe.dto.js";

// One-click unsubscribe (TASK-061, ADR-080). The target always comes from the stored List-Unsubscribe header of a
// message in one of the caller's own mailboxes; a request never carries a URL or address.

/** Requests that reach the network or send mail, per user and sliding window (the link method only records). */
export const UNSUBSCRIBE_LIMITS = [
  { windowSeconds: 3600, requests: 30 },
  { windowSeconds: 86_400, requests: 200 },
] as const;

const NOT_FOUND = () => new ApiException("not_found", "Message not found");
const NONE = () => new ApiException("conflict", "The message offers no unsubscribe", [{ field: "id", issue: "no_unsubscribe" }]);

@Injectable()
export class UnsubscribeService {
  private readonly log = new Logger("Unsubscribe");
  // One request per user at a time (a double click must not POST twice); few in the whole process.
  private readonly perUser = new KeyedLimiter(1, 2);
  private readonly total = new KeyedLimiter(8, 100);

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(DraftsService) private readonly drafts: DraftsService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(ONE_CLICK_POLICY) private readonly policy: OneClickPolicy,
  ) {}

  async unsubscribe(p: Principal, messageId: string): Promise<UnsubscribeResultDto> {
    return this.perUser.run(p.userId, () => this.total.run("all", () => this.run(p, messageId)));
  }

  private async run(p: Principal, messageId: string): Promise<UnsubscribeResultDto> {
    const scope = await scopeOf(this.db, p);
    if (!scope.mailboxIds.length) throw NOT_FOUND();
    const row = await this.db
      .selectFrom("messages as m")
      .select(["m.id", "m.mailbox_id", ...UNSUBSCRIBE_COLUMNS, OWN_COPY.as("own_copy")])
      .where("m.id", "=", messageId)
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.mailbox_id", "in", scope.mailboxIds)
      .executeTakeFirst();
    if (!row) throw NOT_FOUND();
    // Once is enough: a second request (another tab, a retry) reports what was done and sends nothing again.
    if (row.unsubscribed_at && row.unsubscribed_via) return { via: row.unsubscribed_via, unsubscribedAt: new Date(row.unsubscribed_at).toISOString() };
    const offer = unsubscribeOf(row);
    if (!offer) throw NONE();

    if (offer.method !== "link") await this.countRequest(p, messageId, offer.method);
    if (offer.method === "one_click") {
      try {
        await postOneClick(row.unsubscribe_url!, this.policy);
      } catch (error) {
        // Ids and the reason only: the URL is the sender's and may carry the user's own token.
        this.log.warn({ msg: "one-click unsubscribe failed", messageId, reason: error instanceof OneClickError ? error.reason : "failed", status: error instanceof OneClickError ? error.status : undefined });
        throw new ApiException("unsubscribe_failed", "The sender's unsubscribe endpoint did not accept the request");
      }
    } else if (offer.method === "mailto") {
      await this.sendMail(p, row.mailbox_id, row.unsubscribe_mailto!);
    }

    return this.db.transaction().execute(async (trx) => {
      const done = await trx
        .updateTable("messages")
        .set({ unsubscribed_at: sql<Date>`coalesce(unsubscribed_at, now())`, unsubscribed_via: sql<UnsubscribeVia>`coalesce(unsubscribed_via, ${offer.method})` })
        .where("id", "=", messageId)
        .where("tenant_id", "=", p.tenantId)
        .returning(["unsubscribed_at", "unsubscribed_via"])
        .executeTakeFirstOrThrow();
      // The user's other devices show the new state with the message's next refresh; ids only.
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "message", entityId: messageId, op: "upsert" });
      return { via: done.unsubscribed_via!, unsubscribedAt: new Date(done.unsubscribed_at!).toISOString() };
    });
  }

  /** Counts a request that reaches the network or sends mail (audit log), refusing it over UNSUBSCRIBE_LIMITS. */
  private async countRequest(p: Principal, messageId: string, method: "one_click" | "mailto"): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`unsubscribe:${p.userId}`}, 0))`.execute(trx);
      for (const limit of UNSUBSCRIBE_LIMITS) {
        const w = await trx
          .selectFrom("audit_log")
          .select(sql<string>`count(*)`.as("n"))
          .where("tenant_id", "=", p.tenantId)
          .where("user_id", "=", p.userId)
          .where("action", "in", ["unsubscribe.one_click", "unsubscribe.mailto"])
          .where("at", ">", sql<Date>`now() - make_interval(secs => ${limit.windowSeconds})`)
          .executeTakeFirstOrThrow();
        if (Number(w.n) >= limit.requests) throw new ApiException("rate_limited", "Too many unsubscribe requests");
      }
      await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: `unsubscribe.${method}`, target: `message:${messageId}` }).execute();
    });
  }

  /** The unsubscribe mail, from the mailbox that received the message, through the normal send pipeline (no undo wait). */
  private async sendMail(p: Principal, mailboxId: string, uri: string): Promise<void> {
    const mail = parseUnsubscribeMailto(uri)!;
    const draft = await this.drafts.create(p, { mailboxId, to: [{ address: mail.address }], cc: [], bcc: [], subject: mail.subject, html: "", text: mail.body, attachmentIds: [] });
    try {
      await this.outbox.send(p, draft.id, { undoSeconds: 0 });
    } catch (error) {
      await this.drafts.remove(p, draft.id).catch(() => undefined);
      throw error;
    }
  }
}
