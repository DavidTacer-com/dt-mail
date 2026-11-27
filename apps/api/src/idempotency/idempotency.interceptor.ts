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

export function requestHash(method: string, route: string, body: unknown): Buffer {
  return createHash("sha256").update(`${method}\n${route}\n${canonicalJson(body)}`).digest();
}

/** The header value when it is a valid key; throws validation_failed otherwise. */
export function parseIdempotencyKey(header: string | string[]): string {
  if (typeof header === "string" && KEY_PATTERN.test(header)) return header;
  throw new ApiException("validation_failed", "Invalid Idempotency-Key", [{ field: "Idempotency-Key", issue: "invalid" }]);
}

/**
 * Runs a mutating handler at most once per (tenant, principal, key). Applies only on routes with an authenticated
 * principal: on public routes the header is ignored, because a shared "anonymous" scope would let one caller replay
 * another caller's stored response (for sign-in that would be a session).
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
    const scope = { tenant_id: principal.tenantId, principal: `user:${principal.userId}`, key };
    const hash = requestHash(method, route, req.body);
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
        .select(["request_hash", "state", "response_status", "response_body", sql<boolean>`expires_at <= now()`.as("expired")])
        .executeTakeFirst();
      if (!row) continue;
      if (row.expired) {
        await this.deleteRow(scope, sql`expires_at <= now()`);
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
    // Stored as the JSON text the client receives, so a replay is byte-identical in content.
    const stored = body === undefined ? null : JSON.stringify(body);
    await this.db
      .updateTable("idempotency_keys")
      .set({ state: "completed", response_status: status, response_body: stored })
      .where("tenant_id", "=", scope.tenant_id)
      .where("principal", "=", scope.principal)
      .where("key", "=", scope.key)
      .execute();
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
