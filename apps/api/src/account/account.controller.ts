import { Controller, Get, Header, Inject, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { snoozedInboxCounts, sql, type Database, type Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { countThreads } from "../mail/mail.queries.js";
import { mailboxDtos } from "./mailboxes.service.js";
import { FolderListDto, FolderQueryDto, IdentityListDto, MailboxListDto, VIEWS, ViewListDto, type View } from "./account.dto.js";

/** Account data for the web shell (TASK-030): mailboxes, folders with counts, unified views, sender identities. */
@ApiTags("account")
@ApiAuth()
@Controller()
export class AccountController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  @Get("mailboxes")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: MailboxListDto })
  @ApiErrors("unauthenticated")
  async mailboxes(@CurrentPrincipal() p: Principal): Promise<MailboxListDto> {
    return { items: await mailboxDtos(this.db, p) };
  }

  @Get("folders")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: FolderListDto })
  @ApiErrors("validation_failed", "unauthenticated", "not_found")
  async folders(@CurrentPrincipal() p: Principal, @Query() query: FolderQueryDto): Promise<FolderListDto> {
    if (query.mailboxId) {
      const own = await this.db.selectFrom("mailboxes").select("id").where("id", "=", query.mailboxId).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("status", "<>", "removing").executeTakeFirst();
      if (!own) throw new ApiException("not_found", "Mailbox not found");
    }
    let q = this.db
      .selectFrom("folders as f")
      .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
      .leftJoin("message_locations as l", "l.folder_id", "f.id")
      .select([
        "f.id",
        "f.mailbox_id",
        "f.name",
        "f.path",
        "f.parent_path",
        "f.special_use",
        sql<string>`count(l.uid)`.as("total"),
        sql<string>`count(l.uid) filter (where not l.seen)`.as("unread"),
      ])
      .where("f.tenant_id", "=", p.tenantId)
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.user_id", "=", p.userId)
      .where("m.status", "<>", "removing")
      .where("f.missing_since", "is", null)
      .where("f.selectable", "=", true)
      // A role folder the server refused to create is not shown; one still being created is (ADR-044).
      .where((eb) => eb.or([eb("f.server_create", "is", null), eb("f.server_create", "=", "pending")]))
      .groupBy(["f.id", "f.mailbox_id", "f.name", "f.path", "f.parent_path", "f.special_use"])
      .orderBy("f.mailbox_id")
      .orderBy("f.path");
    if (query.mailboxId) q = q.where("f.mailbox_id", "=", query.mailboxId);
    const rows = await q.execute();
    // A snoozed conversation is not in the Inbox list, so its mail is not in the Inbox's counts either (TASK-059).
    const snoozed = await snoozedInboxCounts(this.db, p.tenantId, p.userId);
    return {
      items: rows.map((r) => ({
        id: r.id,
        mailboxId: r.mailbox_id,
        name: r.name,
        path: r.path,
        parentPath: r.parent_path,
        specialUse: r.special_use,
        unreadCount: Math.max(0, Number(r.unread) - (snoozed.get(r.id)?.unread ?? 0)),
        totalCount: Math.max(0, Number(r.total) - (snoozed.get(r.id)?.total ?? 0)),
      })),
    };
  }

  /**
   * Unified views across all of the user's mailboxes: each role view sums the folders with that role; `starred` counts
   * distinct flagged messages wherever they are. These count messages (locations), not threads, except the Drafts
   * total, which is the number of conversations the Drafts list shows (TASK-055).
   */
  @Get("views")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: ViewListDto })
  @ApiErrors("unauthenticated")
  async views(@CurrentPrincipal() p: Principal): Promise<ViewListDto> {
    const byRole = await this.db
      .selectFrom("folders as f")
      .innerJoin("mailboxes as m", "m.id", "f.mailbox_id")
      .innerJoin("message_locations as l", "l.folder_id", "f.id")
      .select(["f.special_use", sql<string>`count(*)`.as("total"), sql<string>`count(*) filter (where not l.seen)`.as("unread")])
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.user_id", "=", p.userId)
      .where("m.status", "<>", "removing")
      .where("f.missing_since", "is", null)
      .where("f.special_use", "in", ["inbox", "drafts", "sent", "archive", "trash", "junk"])
      .groupBy("f.special_use")
      .execute();
    const starred = await this.db
      .selectFrom("messages as msg")
      .innerJoin("mailboxes as m", "m.id", "msg.mailbox_id")
      .select([sql<string>`count(*)`.as("total"), sql<string>`count(*) filter (where not msg.seen)`.as("unread")])
      .where("m.tenant_id", "=", p.tenantId)
      .where("m.user_id", "=", p.userId)
      .where("m.status", "<>", "removing")
      .where("msg.flagged", "=", true)
      // Like Gmail: starred mail in Trash or Junk does not count, nor mail whose only folder vanished from the server.
      .where((eb) =>
        eb.exists(
          eb
            .selectFrom("message_locations as l")
            .innerJoin("folders as f", "f.id", "l.folder_id")
            .select(sql`1`.as("one"))
            .whereRef("l.message_id", "=", "msg.id")
            .where("f.missing_since", "is", null)
            .where((e) => e.or([e("f.special_use", "is", null), e("f.special_use", "not in", ["trash", "junk"])])),
        ),
      )
      .executeTakeFirstOrThrow();
    const counts = new Map<string, { total: number; unread: number }>(byRole.map((r) => [r.special_use!, { total: Number(r.total), unread: Number(r.unread) }]));
    // Snoozed mail is out of the Inbox until it wakes (TASK-059): left out of the Inbox's numbers as from its list.
    const inbox = counts.get("inbox");
    if (inbox) {
      let total = 0;
      let unread = 0;
      for (const c of (await snoozedInboxCounts(this.db, p.tenantId, p.userId)).values()) {
        total += c.total;
        unread += c.unread;
      }
      counts.set("inbox", { total: Math.max(0, inbox.total - total), unread: Math.max(0, inbox.unread - unread) });
    }
    counts.set("starred", { total: Number(starred.total), unread: Number(starred.unread) });
    // Osnutki shows a total, and the user sees conversations, not locations (TASK-055): the number the Drafts list has,
    // by the list's own query (one draft can have several copies, a conversation several drafts, `\Draft` copies sit
    // outside Drafts).
    counts.set("drafts", { total: (await countThreads(this.db, p, { view: "drafts" })).threads, unread: counts.get("drafts")?.unread ?? 0 });
    return { items: VIEWS.map((view: View) => ({ view, unreadCount: counts.get(view)?.unread ?? 0, totalCount: counts.get(view)?.total ?? 0 })) };
  }

  @Get("identities")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: IdentityListDto })
  @ApiErrors("unauthenticated")
  async identities(@CurrentPrincipal() p: Principal): Promise<IdentityListDto> {
    const user = await this.db.selectFrom("users").select("primary_mailbox_id").where("id", "=", p.userId).where("tenant_id", "=", p.tenantId).executeTakeFirstOrThrow();
    const rows = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "display_name", "signature_html", "signature_mode", "signature_on_new", "signature_on_reply"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .orderBy("created_at")
      .execute();
    return { items: rows.map((r) => ({ mailboxId: r.id, address: r.address, displayName: r.display_name, signatureHtml: r.signature_html, signatureMode: r.signature_mode, signatureOnNew: r.signature_on_new, signatureOnReply: r.signature_on_reply, isDefault: r.id === user.primary_mailbox_id })) };
  }
}
