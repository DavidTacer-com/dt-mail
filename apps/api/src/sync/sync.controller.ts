import { Controller, Get, Header, Inject, Query } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import type { Database, Kysely } from "@dt-mail/db";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { cursorField, decodeCursor, encodeCursor } from "../common/cursor.js";
import { ApiErrors } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { SyncQueryDto, SyncResponseDto } from "./sync.dto.js";

const SYNC_CURSOR = { seq: cursorField.bigint } as const;

/** Client sync contract (ADR-013): ordered change records of the current user since the cursor. */
@ApiTags("sync")
@ApiAuth()
@Controller("sync")
export class SyncController {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: SyncResponseDto })
  @ApiErrors("validation_failed", "unauthenticated")
  async get(@CurrentPrincipal() principal: Principal, @Query() query: SyncQueryDto): Promise<SyncResponseDto> {
    const after = query.cursor === undefined ? "0" : String(decodeCursor(query.cursor, SYNC_CURSOR).seq);
    const rows = await this.db
      .selectFrom("changes")
      .select(["seq", "entity", "entity_id", "op", "at"])
      .where("tenant_id", "=", principal.tenantId)
      .where("user_id", "=", principal.userId)
      .where("seq", ">", after)
      .orderBy("seq", "asc")
      .limit(query.limit + 1)
      .execute();
    const changes = rows.slice(0, query.limit);
    return {
      changes: changes.map((r) => ({ seq: r.seq, entity: r.entity, entityId: r.entity_id, op: r.op, at: r.at.toISOString() })),
      cursor: encodeCursor({ seq: changes.at(-1)?.seq ?? after }),
      hasMore: rows.length > query.limit,
    };
  }
}
