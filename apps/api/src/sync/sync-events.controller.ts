import { Controller, Get, Inject, Req, Res } from "@nestjs/common";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { assertSameOrigin } from "../auth/auth.controller.js";
import { ApiAuth } from "../auth/auth.guard.js";
import { CurrentPrincipal, type Principal } from "../auth/principal.js";
import { encodeCursor } from "../common/cursor.js";
import { ApiErrors, ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";
import { RealtimeHub } from "./realtime.hub.js";

/** A client that stops reading: its stream is cut once this much is waiting to be sent. */
const MAX_BUFFERED = 64 * 1024;

/**
 * Server-sent events: "you have new change records" (TASK-017, ADR-042). The client replays `GET /sync` from its cursor
 * on each event; the stream itself carries no data beyond a seq.
 */
@ApiTags("sync")
@ApiAuth()
@Controller("sync")
export class SyncEventsController {
  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(RealtimeHub) private readonly hub: RealtimeHub,
  ) {}

  @Get("events")
  @ApiOkResponse({
    description:
      "`text/event-stream`. First `event: ready` with `data: {\"cursor\"}` (the caller's newest change; use it as the `GET /sync` cursor). " +
      "Then `event: changes` with `data: {\"seq\"}` when new change records exist, `event: resync` when notices may have been lost " +
      "(replay from the cursor), and a `: ping` comment every 25 s. Same-origin only; at most 8 open streams per user (429).",
    content: { "text/event-stream": { schema: { type: "string" } } },
  })
  @ApiErrors("unauthenticated", "forbidden", "rate_limited")
  async events(@CurrentPrincipal() p: Principal, @Req() req: HttpRequest, @Res() res: HttpResponse): Promise<void> {
    assertSameOrigin(req, "Cross-site event stream refused");
    let open = true;
    // Until `ready` is written, an event only marks that one came (a resync follows `ready`).
    let started = false;
    let missed = false;
    const timers: NodeJS.Timeout[] = [];
    const write = (chunk: string) => {
      if (!open) return;
      if (!started) {
        missed = true;
        return;
      }
      res.write(chunk);
      if (res.writableLength > MAX_BUFFERED) close();
    };
    const unsubscribe = this.hub.subscribe(p, {
      changes: (seq) => write(`event: changes\ndata: ${JSON.stringify({ seq })}\n\n`),
      resync: () => write("event: resync\ndata: {}\n\n"),
      end: () => close(),
    });
    if (!unsubscribe) throw new ApiException("rate_limited", "Too many open event streams");
    function close() {
      if (!open) return;
      open = false;
      for (const t of timers) clearInterval(t);
      unsubscribe?.();
      res.end();
    }
    res.on("close", close);

    let head: string;
    try {
      // Subscribed first: a change committed meanwhile is either in this head or arrives as a notice.
      const row = await this.db
        .selectFrom("changes")
        .select((eb) => eb.fn.max("seq").as("seq"))
        .where("tenant_id", "=", p.tenantId)
        .where("user_id", "=", p.userId)
        .executeTakeFirst();
      head = row?.seq ?? "0";
    } catch (e) {
      close();
      throw e;
    }
    if (!open) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform: proxies must not compress or buffer it.
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    started = true;
    write(`retry: 3000\n\nevent: ready\ndata: ${JSON.stringify({ cursor: encodeCursor({ seq: head }) })}\n\n`);
    // A notice (or a listener reconnect) while the head was read may be newer than the head.
    if (missed) write("event: resync\ndata: {}\n\n");
    const { heartbeatMs, recheckMs } = this.hub.options;
    timers.push(setInterval(() => write(": ping\n\n"), heartbeatMs));
    timers.push(
      setInterval(() => {
        void this.sessionAlive(p).then(
          (alive) => alive || close(),
          () => {}, // a failed check keeps the stream; the next one decides
        );
      }, recheckMs),
    );
  }

  /** The checks of the principal sources, without moving the session's idle expiry (an open tab is not activity). */
  private async sessionAlive(p: Principal): Promise<boolean> {
    if (!p.sessionId) return true;
    const row = await this.db
      .selectFrom("sessions as s")
      .leftJoin("devices as d", "d.id", "s.device_id")
      .innerJoin("users as u", "u.id", "s.user_id")
      .select("s.id")
      .where("s.id", "=", p.sessionId)
      .where("s.tenant_id", "=", p.tenantId)
      .where("s.revoked_at", "is", null)
      .where("s.expires_at", ">", sql<Date>`now()`)
      .where((eb) => eb.or([eb("s.max_expires_at", "is", null), eb("s.max_expires_at", ">", sql<Date>`now()`)]))
      .where("d.revoked_at", "is", null)
      .where("u.status", "=", "active")
      .executeTakeFirst();
    return !!row;
  }
}
