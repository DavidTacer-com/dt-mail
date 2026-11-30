import { Controller, Get, Header, Inject, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { scopeOf } from "../mail/mail.queries.js";
import { ContactSuggestionsDto, SuggestQueryDto } from "./contacts.dto.js";
import { suggestContacts } from "./contacts.queries.js";

/** Recipient suggestions (TASK-039, ADR-052). Neither the query nor the result is ever logged. */
@ApiTags("contacts")
@ApiAuth()
@Controller("contacts")
export class ContactsController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  /**
   * Addresses the caller has sent to or received mail from, across all their mailboxes, that start with `q` or whose
   * name has a word starting with it (case- and accent-insensitive). People the caller sent to come first, then people
   * who only wrote to them; within each by how often and how recently. Their own addresses, no-reply-like and bulk
   * senders (unless sent to) are left out. Only the caller's own contacts are ever read.
   */
  @Get("suggest")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: ContactSuggestionsDto })
  @ApiErrors("validation_failed", "unauthenticated")
  async suggest(@CurrentPrincipal() p: Principal, @Query() q: SuggestQueryDto): Promise<ContactSuggestionsDto> {
    const scope = await scopeOf(this.db, p);
    const items = await suggestContacts(this.db, { tenantId: p.tenantId, userId: p.userId, mailboxIds: scope.mailboxIds, self: scope.self, q: q.q, limit: q.limit });
    return { items };
  }
}
