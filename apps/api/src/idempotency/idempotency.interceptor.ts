import { createHash } from "node:crypto";
import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from "@nestjs/common";
import { from, lastValueFrom, type Observable } from "rxjs";
import { sql, type Database, type IdempotencyMethod, type Kysely } from "@dt-mail/db";
import { principalOf } from "../auth/principal.js";
import { ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import { DB } from "../db/db.module.js";

// Idempotency-Key on mutating requests (ADR-013, ADR-022, TASK-004b §6).

export const IDEMPOTENCY_HEADER = "idempotency-key";
export const REPLAYED_HEADER = "Idempotent-Replayed";
const METHODS = new Set<string>(["POST", "PUT", "PATCH", "DELETE"]);
const KEY_PATTERN = /^[ -~]{1,255}$/;

/** JSON with object keys sorted at every level, so equal bodies hash equally whatever their key order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const entries = Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Over method, route template, concrete path with query, and canonical body: another target is another request. */
export function requestHash(method: string, route: string, url: string, body: unknown): Buffer {
  return createHash("sha256").update(`${method}\n${route}\n${url}\n${canonicalJson(withoutSecrets(body))}`).digest();
}

/**
 * `password` values left out of the stored hash (TASK-007b review): an unsalted hash over a body with a mailbox password
 * would let a database reader test guesses offline. A reuse of the same key with another password replays the stored
 * response, as for any request the same caller already made.
 */
function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === "password" ? "[secret]" : withoutSecrets(v)]));
  }
  return value;
}

/** An `in_progress` row older than this is abandoned (its process died) and is claimed again. */
export const IN_PROGRESS_LEASE_SECONDS = 120;

/** The header value when it is a valid key; throws validation_failed otherwise. */
export function parseIdempotencyKey(header: string | string[]): string {
  if (typeof header === "string" && KEY_PATTERN.test(header)) return header;
  throw new ApiException("validation_failed", "Invalid Idempotency-Key", [{ field: "Idempotency-Key", issue: "invalid" }]);
}

/**
 * Runs a mutating handler at most once per (tenant, principal, key). Applies only on routes with an authenticated
 * principal: on public routes the header is ignored, because a shared "anonymous" scope would let one caller replay
 * another caller's stored response (for sign-in that would be a session). Streamed bodies (StreamableFile) and
 * headers set at runtime are not stored; mutating handlers return plain JSON.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<HttpRequest & { body?: unknown }>();
    const header = req.headers[IDEMPOTENCY_HEADER];
    const principal = principalOf(req);
    if (!METHODS.has(req.method ?? "") || header === undefined || !principal) return next.handle();
    const key = parseIdempotencyKey(header);
    const method = req.method as IdempotencyMethod;
    const route = req.route?.path ?? "unmatched";
    const scope = { tenant_id: principal.tenantId, principal: `user:${principal.userId.toLowerCase()}`, key };
    const url = (req as { originalUrl?: string }).originalUrl ?? req.url ?? "";
    const hash = requestHash(method, route, url, req.body);
    return from(this.run(scope, method, route, hash, next, http.getResponse<HttpResponse>()));
  }

  private async run(
    scope: { tenant_id: string; principal: string; key: string },
    method: IdempotencyMethod,
    route: string,
    hash: Buffer,
    next: CallHandler,
    res: HttpResponse,
  ): Promise<unknown> {
    const where = this.db
      .selectFrom("idempotency_keys")
      .where("tenant_id", "=", scope.tenant_id)
      .where("principal", "=", scope.principal)
      .where("key", "=", scope.key);
    for (let attempt = 0; ; attempt++) {
      // A row can vanish between our insert and select (its request failed, or it expired); claim it again, but
      // never loop forever.
      if (attempt === 3) throw new ApiException("idempotency_in_progress", "A request with this Idempotency-Key is still in progress");
      const inserted = await this.db
        .insertInto("idempotency_keys")
        .values({ ...scope, method, route, request_hash: hash })
        .onConflict((oc) => oc.doNothing())
        .returning("key")
        .executeTakeFirst();
      if (inserted) break;
      const row = await where
        .select([
          "request_hash",
          "state",
          "response_status",
          "response_body",
          sql<boolean>`expires_at <= now()`.as("expired"),
          sql<boolean>`state = 'in_progress' and created_at <= now() - make_interval(secs => ${IN_PROGRESS_LEASE_SECONDS})`.as("abandoned"),
        ])
        .executeTakeFirst();
      if (!row) continue;
      if (row.expired || row.abandoned) {
        await this.deleteRow(
          scope,
          sql`(expires_at <= now() or (state = 'in_progress' and created_at <= now() - make_interval(secs => ${IN_PROGRESS_LEASE_SECONDS})))`,
        );
        continue;
      }
      if (!row.request_hash.equals(hash)) {
        throw new ApiException("idempotency_key_reuse", "Idempotency-Key was used with another request");
      }
      if (row.state === "in_progress") {
        throw new ApiException("idempotency_in_progress", "A request with this Idempotency-Key is still in progress");
      }
      res.status(row.response_status ?? 200);
      res.setHeader(REPLAYED_HEADER, "true");
      return row.response_body;
    }

    let body: unknown;
    try {
      body = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (error) {
      await this.deleteRow(scope);
      throw error;
    }
    const status = res.statusCode;
    if (status >= 500) {
      await this.deleteRow(scope);
      return body;
    }
    try {
      // Stored as the JSON text the client receives, so a replay is byte-identical in content.
      const stored = body === undefined ? null : JSON.stringify(body);
      await this.db
        .updateTable("idempotency_keys")
        .set({ state: "completed", response_status: status, response_body: stored })
        .where("tenant_id", "=", scope.tenant_id)
        .where("principal", "=", scope.principal)
        .where("key", "=", scope.key)
        .execute();
    } catch (error) {
      // Never leave the key blocked as in_progress; the lease covers the case where this delete fails too.
      await this.deleteRow(scope).catch(() => undefined);
      throw error;
    }
    return body;
  }

  private async deleteRow(scope: { tenant_id: string; principal: string; key: string }, extra?: ReturnType<typeof sql<boolean>>) {
    let q = this.db
      .deleteFrom("idempotency_keys")
      .where("tenant_id", "=", scope.tenant_id)
      .where("principal", "=", scope.principal)
      .where("key", "=", scope.key);
    if (extra) q = q.where(extra);
    await q.execute();
  }
}
